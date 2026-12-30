import { existsSync, realpathSync } from "node:fs";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DEFAULT_BASE_URL, VERSION } from "../client.js";
import { TrakyoAPIError, TrakyoError } from "../errors.js";
import { Trakyo } from "../trakyo.js";
import type { ResponseBody } from "../types.js";
import { configPath, deleteConfig, gitignoreCovers, keyFromDotenv, readConfig, upsertDotenv, writeConfig } from "./config.js";
import { promptHidden } from "./prompt.js";
import { loadPlaywrightFrom, verifyCommand, type PlaywrightLike } from "./verify.js";

const HELP = `trakyo ${VERSION}: attribution for your app, from the terminal

Usage
  npx trakyo init              Make a free test workspace and save its key to .env
  npx trakyo login             Save an API key you already have (asks; or --key - to pipe it)
  npx trakyo whoami            Show the key in use and its account
  npx trakyo claim             Print a fresh link to keep your test workspace
  npx trakyo verify [--url U] [--visitor ID]   Check the setup, step by step, until a sale is credited to a link
  npx trakyo api <METHOD> <path> [--data JSON]   Call any endpoint
  npx trakyo logout            Forget the saved key

Options
  --json        Machine-readable output (for scripts and AI agents)
  --key K       Use this key for one command
  --file F      Where init writes the key (default .env.local if it exists, else .env)
  --force       Let init replace a TRAKYO_API_KEY that is already in the file
  --base-url U  Another API host (default ${DEFAULT_BASE_URL})
  --url U       verify: the page to check (localhost is fine)
  --visitor ID  verify: the visitor id (window.trakyo_id) to follow

verify exit codes
  0   attributed: a sale is credited to the link that earned it
  10  no_visit             the server has never seen this visitor
  11  visit_not_from_link  visited, but not through a Trakyo link
  12  visit_from_link      visited through a link; no sale yet
  13  converted_unattributed  a sale arrived but is not credited to a link
  14  unknown status (a newer API; see --json)
  20  waiting for a visit: follow the printed steps, then run again with --visitor
  1   API or network error     2  usage error

Docs: https://trakyo.io/docs   API keys: https://app.trakyo.io/api-mcp`;

interface Io {
  out: (s: string) => void;
  err: (s: string) => void;
  cwd: string;
  env: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  configFile?: string;
  prompt?: (q: string) => Promise<string>;
  readStdin?: () => Promise<string>;
  loadPlaywright?: (cwd: string) => Promise<PlaywrightLike | undefined>;
}

type Flags = {
  json?: boolean; key?: string; file?: string; force?: boolean; "base-url"?: string; data?: string; help?: boolean; version?: boolean;
  url?: string; visitor?: string;
};

export async function run(argv: string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        json: { type: "boolean" }, key: { type: "string" }, file: { type: "string" }, force: { type: "boolean" },
        "base-url": { type: "string" }, data: { type: "string", short: "d" }, help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" }, url: { type: "string" }, visitor: { type: "string" },
      },
    });
  } catch (e) {
    io.err(`${(e as Error).message}\n\nRun \`npx trakyo --help\`.`);
    return 2;
  }
  const flags = parsed.values as Flags;
  const [cmd, ...rest] = parsed.positionals;
  if (flags.version) { io.out(VERSION); return 0; }
  if (flags.help || !cmd || cmd === "help") { io.out(HELP); return cmd || flags.help ? 0 : 0; }

  const configFile = io.configFile ?? configPath(io.env);
  const baseURL = flags["base-url"] ?? io.env.TRAKYO_BASE_URL ?? (await readConfig(configFile)).baseURL ?? DEFAULT_BASE_URL;
  const emit = (human: string, data: unknown) => io.out(flags.json ? JSON.stringify(data, null, 2) : human);

  try {
    switch (cmd) {
      case "init": return await init(flags, io, baseURL, emit);
      case "login": return await login(flags, io, baseURL, configFile, emit);
      case "logout": {
        const removed = await deleteConfig(configFile);
        emit(removed ? `Forgot the key saved in ${configFile}.` : "No saved key.", { removed });
        return 0;
      }
      case "verify": {
        const t = await client(flags, io, baseURL, configFile);
        return await verifyCommand({ url: flags.url, visitor: flags.visitor, json: flags.json }, {
          t, out: io.out, err: io.err, cwd: io.cwd, loadPlaywright: io.loadPlaywright ?? loadPlaywrightFrom,
        });
      }
      case "whoami": {
        const t = await client(flags, io, baseURL, configFile);
        const self = await t.keys.self();
        emit(describeKey(self as KeySelf), self);
        return 0;
      }
      case "claim": {
        const t = await client(flags, io, baseURL, configFile);
        const r = (await t.post("/v1/sandbox/claim-link")) as { claim_url?: string };
        emit(`Open this link to keep the workspace, free:\n  ${r.claim_url}`, r);
        return 0;
      }
      case "api": {
        const [method, path] = rest;
        if (!method || !path || !/^(get|post|put|patch|delete)$/i.test(method) || !path.startsWith("/")) {
          io.err("Usage: npx trakyo api <GET|POST|PUT|PATCH|DELETE> </v1/path?query> [--data '{…}']");
          return 2;
        }
        let body: unknown;
        if (flags.data !== undefined && /^get$/i.test(method)) { io.err("A GET carries no body: put parameters in the query (?a=1)."); return 2; }
        if (flags.data !== undefined) {
          try { body = JSON.parse(flags.data); } catch { io.err("--data is not valid JSON."); return 2; }
        }
        const t = await client(flags, io, baseURL, configFile);
        const at = path.indexOf("?");
        const p = at === -1 ? path : path.slice(0, at);
        let query: Record<string, string | string[]> | undefined;
        if (at !== -1) {
          query = {};
          for (const [k, v] of new URLSearchParams(path.slice(at + 1))) {
            const prev = query[k];
            query[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
          }
        }
        const res = await t.request(method.toLowerCase() as never, p, { query, body });
        io.out(JSON.stringify(res, null, 2));
        return 0;
      }
      default:
        io.err(`Unknown command "${cmd}".\n\n${HELP}`);
        return 2;
    }
  } catch (e) {
    return fail(e, io, flags.json);
  }
}

type Emit = (human: string, data: unknown) => void;
/** The sandbox response, plus the tracking host the newer API returns. */
type SandboxWorkspace = ResponseBody<"/v1/sandbox", "post"> & { tracking_host?: string };
interface KeySelf { id?: string; scopes?: string[] | null; account?: { id?: string; name?: string | null; email?: string | null; plan?: string | null } | null; [k: string]: unknown }

function describeKey(self: KeySelf): string {
  const a = self.account ?? {};
  const who = [a.name, a.email].filter(Boolean).join(", ") || a.id || "unknown account";
  const scopes = self.scopes?.length ? self.scopes.join(" ") : "all";
  return `Key ${self.id ?? "?"} acts on ${who}${a.plan ? ` (${a.plan})` : ""}\nScopes: ${scopes}`;
}

async function init(flags: Flags, io: Io, baseURL: string, emit: Emit): Promise<number> {
  // Not --env-file: Node itself takes that flag from the command line before the CLI runs.
  const file = flags.file ?? (existsSync(join(io.cwd, ".env.local")) ? ".env.local" : ".env");
  const path = resolve(io.cwd, file);
  const before = existsSync(path) ? await readFile(path, "utf8") : "";
  if (keyFromDotenv(before) && !flags.force) {
    io.err(`${file} already has TRAKYO_API_KEY. Run \`npx trakyo whoami\` to check it, or add --force to replace it with a new test workspace.`);
    return 1;
  }

  const ws = (await Trakyo.createSandbox({ baseURL, fetch: io.fetch, userAgent: `trakyo-cli/${VERSION}` })) as SandboxWorkspace;
  const after = upsertDotenv(before, ws.api_key, true)!;
  try {
    if (existsSync(path)) await chmod(path, 0o600); // tighten an old file before the key goes in
    await writeFile(path, after, { mode: 0o600 });
    await chmod(path, 0o600); // mode only applies to a new file; an old .env may be 0644
  } catch (e) {
    // The key exists nowhere else: hand it over rather than lose the workspace.
    io.err(`Could not write ${file} (${(e as Error).message}). Your key, shown once: ${ws.api_key}\nKeep it: ${ws.claim_url}`);
    return 1;
  }

  const gi = join(io.cwd, ".gitignore");
  const ignored = existsSync(gi) && gitignoreCovers(await readFile(gi, "utf8"), file);
  const warn = ignored ? "" : `\n\n  ! ${file} is not in .gitignore. Add it before you commit: the key is secret.`;

  const human = [
    `Test workspace ready. Key saved to ${file} as TRAKYO_API_KEY.`,
    "",
    `  Keep it, free:  ${ws.claim_url}`,
    `                  Give this link to a person. Unclaimed, it is deleted ${new Date(ws.expires_at).toUTCString()}.`,
    "",
    "  Track visits: put this in every page's <head>",
    indent(ws.tracking_script, 4),
    ...(ws.tracking_host ? [`  Tracking host: ${ws.tracking_host}`] : []),
    "",
    "  Or from code:",
    "    npm install trakyo",
    `    import { Trakyo } from "trakyo";`,
    "    const trakyo = new Trakyo(); // reads TRAKYO_API_KEY",
    "",
    `  MCP server for your AI client: ${ws.links.mcp}`,
    `  Docs: ${ws.links.docs}`,
    "",
    "  Next, check the setup on your page (runs on localhost too):",
    "    npx trakyo verify --url http://localhost:3000",
  ].join("\n") + warn;
  // --json carries the key: an agent runs init to get one. The human text never repeats it.
  emit(human, { ...ws, env_file: file, gitignored: ignored });
  return 0;
}

async function login(flags: Flags, io: Io, baseURL: string, configFile: string, emit: Emit): Promise<number> {
  let key = flags.key === "-" ? (io.readStdin ? (await io.readStdin()).trim() : undefined) : (flags.key ?? io.env.TRAKYO_API_KEY);
  if (!key) {
    if (!io.prompt) { io.err("No key. Pipe it in (`… | npx trakyo login --key -`), or set TRAKYO_API_KEY."); return 2; }
    io.err("Paste an API key (from https://app.trakyo.io/api-mcp). It won't be shown.");
    key = (await io.prompt("API key: ")).trim();
  }
  if (!/^tky_(live|test)_\S+$/.test(key)) {
    io.err("That doesn't look like a Trakyo key: they start with tky_live_ or tky_test_.");
    return 1;
  }
  const t = new Trakyo({ apiKey: key, baseURL, fetch: io.fetch, userAgent: `trakyo-cli/${VERSION}` });
  const self = (await t.keys.self()) as KeySelf;
  const cfg = await readConfig(configFile);
  const { baseURL: _old, ...keep } = cfg;
  // The key was checked on this host: store it with this host, the default one included.
  await writeConfig({ ...keep, apiKey: key, ...(baseURL !== DEFAULT_BASE_URL ? { baseURL } : {}) }, configFile);
  emit(`Saved to ${configFile}.\n${describeKey(self)}`, { saved_to: configFile, key: self });
  return 0;
}

/** --key, then TRAKYO_API_KEY, then .env.local / .env here, then the saved login. */
async function client(flags: Flags, io: Io, baseURL: string, configFile: string): Promise<Trakyo> {
  let key = flags.key ?? io.env.TRAKYO_API_KEY;
  for (const f of [".env.local", ".env"]) {
    if (key) break;
    const p = join(io.cwd, f);
    if (existsSync(p)) key = keyFromDotenv(await readFile(p, "utf8"));
  }
  key ??= (await readConfig(configFile)).apiKey;
  if (!key) throw new TrakyoError("No API key. Run `npx trakyo init` for a free test workspace, or `npx trakyo login`.");
  return new Trakyo({ apiKey: key, baseURL, fetch: io.fetch, userAgent: `trakyo-cli/${VERSION}` });
}

function fail(e: unknown, io: Io, json?: boolean): number {
  if (e instanceof TrakyoAPIError) {
    if (json) io.err(JSON.stringify({ error: e.body, status: e.status }, null, 2));
    else io.err(`Error ${e.status} ${e.code}: ${e.body.message}${e.docUrl ? `\n  ${e.docUrl}` : ""}${e.requestId ? `\n  request ${e.requestId}` : ""}`);
    return 1;
  }
  if (e instanceof TrakyoError) { io.err(json ? JSON.stringify({ error: { code: "client_error", message: e.message } }) : e.message); return 1; }
  io.err(String((e as Error)?.stack ?? e));
  return 1;
}

const indent = (s: string, n: number) => s.split("\n").map((l) => " ".repeat(n) + l).join("\n");

// Run when executed as the bin, under any name or symlink (not when imported by tests).
function isMain(): boolean {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

async function readAll(): Promise<string> {
  let s = "";
  for await (const chunk of process.stdin) s += chunk;
  return s;
}

if (!process.env.VITEST && isMain()) {
  run(process.argv.slice(2), {
    out: (s) => process.stdout.write(s + "\n"),
    err: (s) => process.stderr.write(s + "\n"),
    cwd: process.cwd(),
    env: process.env,
    prompt: process.stdin.isTTY ? promptHidden : undefined,
    readStdin: process.stdin.isTTY ? undefined : readAll,
    loadPlaywright: loadPlaywrightFrom,
  }).then((code) => {
    process.exitCode = code; // let stdout drain; process.exit can cut a piped answer short
  });
}
