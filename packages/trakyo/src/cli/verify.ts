import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { JourneyStatus, SetupJourney } from "../setup.js";
import type { Trakyo } from "../trakyo.js";

/** The content item that marks the links `verify` makes. */
export const VERIFY_TAG = "trakyo-verify";

/**
 * Exit codes of `npx trakyo verify`. 0 is the only success; each other status has its own code so a
 * script or an agent can branch on it. 1 is an API or network error, 2 a usage error (as everywhere).
 */
export const VERIFY_EXIT = {
  attributed: 0,
  error: 1,
  usage: 2,
  no_visit: 10,
  visit_not_from_link: 11,
  visit_from_link: 12,
  converted_unattributed: 13,
  unknown_status: 14,
  waiting_for_visitor: 20,
} as const;

const STATUS_EXIT: Record<JourneyStatus, number> = {
  attributed: VERIFY_EXIT.attributed,
  no_visit: VERIFY_EXIT.no_visit,
  visit_not_from_link: VERIFY_EXIT.visit_not_from_link,
  visit_from_link: VERIFY_EXIT.visit_from_link,
  converted_unattributed: VERIFY_EXIT.converted_unattributed,
};

/** Hosts the server cannot fetch: the static page check skips them, the visit check covers them. */
export function isLocalUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

/**
 * The same destination, as the API may tidy it (host case, a trailing slash on an empty path). Test links
 * keep a generated key: an unclaimed workspace may not name one (the database refuses a custom slug).
 */
export function sameDestination(a: string, b: string): boolean {
  const norm = (u: string) => {
    try {
      const x = new URL(u);
      return `${x.protocol}//${x.host.toLowerCase()}${x.pathname === "/" ? "" : x.pathname.replace(/\/$/, "")}${x.search}`;
    } catch {
      return u;
    }
  };
  return norm(a) === norm(b);
}

export interface TestLink {
  short_link: string;
  reused: boolean;
}

/**
 * The test link to `url`: the one from an earlier run when there is one, else a new one. Links made
 * here sit on their own content item (`trakyo-verify`); an earlier one to the same page is reused.
 */
export async function findOrCreateTestLink(t: Trakyo, url: string): Promise<TestLink> {
  for await (const link of t.paginate("/v1/links", { query: { limit: 100 } })) {
    if (typeof link.url === "string" && sameDestination(link.url, url)) return { short_link: link.short_link, reused: true };
  }
  // A link needs a content item; this one is ours, created once per run that makes a new link.
  const content = (await t.post("/v1/content", { body: { source: VERIFY_TAG, name: VERIFY_TAG } })) as { id: string };
  const created = await t.links.create({ url, content_item_id: content.id });
  return { short_link: created.short_link, reused: false };
}

/** An ordinary desktop Chrome, so the test click is recorded like a person's. */
export const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** The part of Playwright this command uses. Playwright is optional: it is never a dependency. */
export interface PlaywrightLike {
  chromium: {
    launch(options: { headless: boolean }): Promise<{
      newPage(options?: { userAgent?: string }): Promise<{
        goto(url: string, options?: { waitUntil?: string }): Promise<unknown>;
        waitForFunction(fn: () => unknown, arg: undefined, options: { timeout: number }): Promise<{ jsonValue(): Promise<unknown> }>;
      }>;
      close(): Promise<void>;
    }>;
  };
}

/** Playwright from the project in `cwd`, or undefined when it is not installed there. */
export async function loadPlaywrightFrom(cwd: string): Promise<PlaywrightLike | undefined> {
  let file: string;
  try {
    file = createRequire(join(cwd, "index.js")).resolve("playwright");
  } catch {
    return undefined;
  }
  const mod = (await import(pathToFileURL(file).href)) as Partial<PlaywrightLike> & { default?: Partial<PlaywrightLike> };
  const chromium = mod.chromium ?? mod.default?.chromium;
  return chromium ? ({ chromium } as PlaywrightLike) : undefined;
}

/** Opens the test link in headless Chromium and reads `window.trakyo_id`. Undefined when none appears. */
export async function visitorFromBrowser(
  pw: PlaywrightLike,
  link: string,
  timeoutMs = 20_000,
  onProblem?: (problem: "launch" | "no_id") => void,
): Promise<string | undefined> {
  let browser: Awaited<ReturnType<PlaywrightLike["chromium"]["launch"]>> | undefined;
  try {
    browser = await pw.chromium.launch({ headless: true });
  } catch {
    // Playwright is there but its browser is not (or cannot start): not a problem with the page.
    onProblem?.("launch");
    return undefined;
  }
  try {
    // Headless Chromium says "HeadlessChrome" in its user agent, and Trakyo's link service treats that as a
    // bot: a plain redirect with no click recorded. So the page says it is an ordinary Chrome.
    const page = await browser.newPage({ userAgent: BROWSER_UA });
    await page.goto(link, { waitUntil: "load" });
    const handle = await page.waitForFunction(() => (window as unknown as { trakyo_id?: unknown }).trakyo_id || undefined, undefined, { timeout: timeoutMs });
    const id = await handle.jsonValue();
    if (typeof id === "string" && id) return id;
    onProblem?.("no_id");
    return undefined;
  } catch {
    onProblem?.("no_id");
    return undefined;
  } finally {
    await browser?.close().catch(() => {});
  }
}

export interface VerifyOptions {
  url?: string;
  visitor?: string;
  json?: boolean;
}

export interface VerifyDeps {
  t: Trakyo;
  out: (s: string) => void;
  err: (s: string) => void;
  cwd: string;
  loadPlaywright?: (cwd: string) => Promise<PlaywrightLike | undefined>;
}

interface Finding { code: string; severity?: string; explain: string; fix?: string; evidence?: string }
interface Verification { status: string; unknown_reason?: string | null; findings?: Finding[] }

/** `npx trakyo verify`: the three steps of setup, each printed as it runs. Returns the exit code. */
export async function verifyCommand(opts: VerifyOptions, deps: VerifyDeps): Promise<number> {
  const { t, out, err } = deps;
  const visitorArg = opts.visitor?.trim();
  if (opts.visitor !== undefined && !visitorArg) {
    err("--visitor needs the trakyo_id from the page (window.trakyo_id).");
    return VERIFY_EXIT.usage;
  }
  if (!opts.url && !visitorArg) {
    err("Give --url <page> to make a test link, or --visitor <trakyo_id> to check a visit.\nRun `npx trakyo verify --help` for the steps.");
    return VERIFY_EXIT.usage;
  }

  // Step 1: the static check of the page.
  let verification: Verification | undefined;
  const notes: string[] = [];
  if (opts.url && isLocalUrl(opts.url)) {
    notes.push(`Page check skipped: the server cannot fetch ${opts.url}. The visit check below covers it.`);
    if (!opts.json) out(notes[0]!);
  } else if (opts.url) {
    verification = (await t.setup.verify(opts.url)) as Verification;
    if (!opts.json) out(formatVerification(verification));
  }

  // Step 2: a test link and a visit, unless a visitor id is already known.
  let visitor = visitorArg;
  if (!visitor && opts.url) {
    const testLink = await findOrCreateTestLink(t, opts.url);
    const pw = await (deps.loadPlaywright ?? loadPlaywrightFrom)(deps.cwd);
    if (!opts.json) {
      out(`\n${testLink.reused ? "Test link (reused)" : "Test link"}: ${testLink.short_link}  ->  ${opts.url}`);
    }
    if (pw) {
      if (!opts.json) out("Opening it in headless Chromium to read the visitor id...");
      visitor = await visitorFromBrowser(pw, testLink.short_link, undefined, (problem) => {
        if (opts.json) return;
        out(
          problem === "launch"
            ? "Playwright is installed, but its Chromium could not start. Run: npx playwright install chromium"
            : "No visitor id appeared on the page. Is the app running, and the tracking script first in its <head>?",
        );
      });
      if (visitor && !opts.json) out(`Visitor id: ${visitor}`);
    }
    if (!visitor) {
      if (opts.json) {
        out(JSON.stringify({ object: "setup_verify_run", notes, verification: verification ?? null, test_link: testLink, status: "waiting_for_visitor" }, null, 2));
      } else {
        out([
          "",
          "Next, in a browser:",
          `  1. Open ${testLink.short_link}`,
          "  2. In your app, do a test signup or purchase.",
          "  3. In the browser console, run: window.trakyo_id",
          `  4. Run: npx trakyo verify --url ${opts.url} --visitor <that id>`,
        ].join("\n"));
      }
      return VERIFY_EXIT.waiting_for_visitor;
    }
    if (!opts.json) out(`Visitor id: ${visitor}`);
  }

  // Step 3: where this visitor stands.
  const journey = (await t.setup.journey(visitor!)) as SetupJourney;
  if (opts.json) {
    out(JSON.stringify(journey, null, 2));
  } else {
    out(formatJourney(journey));
  }
  return STATUS_EXIT[journey.status as JourneyStatus] ?? VERIFY_EXIT.unknown_status;
}

function formatVerification(v: Verification): string {
  const lines = [`Page check: ${v.status}${v.unknown_reason ? ` (${v.unknown_reason})` : ""}`];
  if (!v.findings?.length) lines.push("  No problems found.");
  for (const f of v.findings ?? []) {
    lines.push(`  [${f.severity ?? "info"}] ${f.code}: ${f.explain}`);
    if (f.fix) lines.push(`    fix: ${f.fix}`);
  }
  return lines.join("\n");
}

const LABEL: Record<string, string> = {
  no_visit: "No visit yet",
  visit_not_from_link: "Visit, not from a link",
  visit_from_link: "Visit from a link, no sale yet",
  converted_unattributed: "Sale, not credited to a link",
  attributed: "Attributed: the sale is credited to the link that earned it",
};

function formatJourney(j: SetupJourney): string {
  const lines = [`Status: ${LABEL[j.status] ?? j.status}`, j.next_step];
  lines.push(`Visits: ${j.visitor.visits}${j.visitor.via_tracked_link ? " (via a Trakyo link)" : ""}`);
  for (const c of j.conversions) {
    lines.push(`Sale ${c.external_id}: ${c.attributed ? "credited" : `not credited${c.reason ? ` (${c.reason})` : ""}`}`);
  }
  return lines.join("\n");
}
