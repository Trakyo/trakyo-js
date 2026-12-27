import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_BASE_URL, TrakyoClient, VERSION } from "../client.js";
import { TrakyoAPIError, TrakyoError } from "../errors.js";
import { Trakyo } from "../trakyo.js";
import { configPath, deleteConfig, gitignoreCovers, keyFromDotenv, readConfig, upsertDotenv, writeConfig } from "./config.js";
import { promptHidden } from "./prompt.js";

const HELP = `trakyo ${VERSION}: attribution for your app, from the terminal

Usage
  npx trakyo init              Make a free test workspace and save its key to .env
  npx trakyo login [--key K]   Save an API key you already have
  npx trakyo whoami            Show the key in use and its account
  npx trakyo claim             Print a fresh link to keep your test workspace
  npx trakyo api <METHOD> <path> [--data JSON]   Call any endpoint
  npx trakyo logout            Forget the saved key

Options
  --json        Machine-readable output (for scripts and AI agents)
  --key K       Use this key for one command
  --env-file F  Where init writes the key (default .env.local if it exists, else .env)
  --force       Let init replace a TRAKYO_API_KEY that is already in the file
  --base-url U  Another API host (default ${DEFAULT_BASE_URL})

Docs: https://trakyo.io/docs   API keys: https://app.trakyo.io/api-mcp`;

interface Io {
  out: (s: string) => void;
  err: (s: string) => void;
  cwd: string;
  env: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  configFile?: string;
  prompt?: (q: string) => Promise<string>;
}

type Flags = {
  json?: boolean; key?: string; "env-file"?: string; force?: boolean; "base-url"?: string; data?: string; help?: boolean; version?: boolean;
};

export async function run(argv: string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        json: { type: "boolean" }, key: { type: "string" }, "env-file": { type: "string" }, force: { type: "boolean" },
        "base-url": { type: "string" }, data: { type: "string", short: "d" }, help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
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
        if (flags.data !== undefined) {
          try { body = JSON.parse(flags.data); } catch { io.err("--data is not valid JSON."); return 2; }
        }
        const t = await client(flags, io, baseURL, configFile);
        const [p, q] = path.split("?", 2);
        const query = q ? Object.fromEntries(new URLSearchParams(q)) : undefined;
        const res = await t.request(method.toLowerCase() as never, p!, { query, body });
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
interface KeySelf { id?: string; scopes?: string[] | null; account?: { id?: string; name?: string | null; email?: string | null; plan?: string | null } | null; [k: string]: unknown }

function describeKey(self: KeySelf): string {
  const a = self.account ?? {};
  const who = [a.name, a.email].filter(Boolean).join(", ") || a.id || "unknown account";
  const scopes = self.scopes?.length ? self.scopes.join(" ") : "all";
  return `Key ${self.id ?? "?"} acts on ${who}${a.plan ? ` (${a.plan})` : ""}\nScopes: ${scopes}`;
}

async function init(flags: Flags, io: Io, baseURL: string, emit: Emit): Promise<number> {
  const file = flags["env-file"] ?? (existsSync(join(io.cwd, ".env.local")) ? ".env.local" : ".env");
  const path = join(io.cwd, file);
  const before = existsSync(path) ? await readFile(path, "utf8") : "";
  if (keyFromDotenv(before) && !flags.force) {
    io.err(`${file} already has TRAKYO_API_KEY. Run \`npx trakyo whoami\` to check it, or add --force to replace it with a new test workspace.`);
    return 1;
  }

  const ws = await Trakyo.createSandbox({ baseURL, fetch: io.fetch, userAgent: `trakyo-cli/${VERSION}` });
  const after = upsertDotenv(before, ws.api_key, true)!;
  await writeFile(path, after, { mode: 0o600 });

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
    "",
    "  Or from code:",
    "    npm install trakyo",
    `    import { Trakyo } from "trakyo";`,
    "    const trakyo = new Trakyo(); // reads TRAKYO_API_KEY",
    "",
    `  MCP server for your AI client: ${ws.links.mcp}`,
    `  Docs: ${ws.links.docs}`,
  ].join("\n") + warn;
  // --json carries the key: an agent runs init to get one. The human text never repeats it.
  emit(human, { ...ws, env_file: file, gitignored: ignored });
  return 0;
}

async function login(flags: Flags, io: Io, baseURL: string, configFile: string, emit: Emit): Promise<number> {
  let key = flags.key ?? io.env.TRAKYO_API_KEY;
  if (!key) {
    if (!io.prompt) { io.err("No key. Pass --key, or set TRAKYO_API_KEY."); return 2; }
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
  await writeConfig({ ...cfg, apiKey: key, ...(baseURL !== DEFAULT_BASE_URL ? { baseURL } : {}) }, configFile);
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

// Run when executed as the bin (not when imported by tests).
const isMain = typeof process !== "undefined" && process.argv[1] && /(?:^|[\\/])(cli\.js|main\.ts|trakyo)$/.test(process.argv[1]);
if (isMain && !process.env.VITEST) {
  void TrakyoClient;
  run(process.argv.slice(2), {
    out: (s) => process.stdout.write(s + "\n"),
    err: (s) => process.stderr.write(s + "\n"),
    cwd: process.cwd(),
    env: process.env,
    prompt: process.stdin.isTTY ? promptHidden : undefined,
  }).then((code) => process.exit(code));
}
