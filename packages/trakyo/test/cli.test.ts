import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { gitignoreCovers, keyFromDotenv, upsertDotenv } from "../src/cli/config.js";
import { run } from "../src/cli/main.js";

const SANDBOX = {
  workspace_id: "11111111-1111-4111-8111-111111111111",
  api_key: "tky_test_secret123",
  key_prefix: "tky_test_secr",
  expires_at: "2027-01-03T00:00:00.000Z",
  claim_url: "https://app.trakyo.io/claim/tok",
  plan: "sandbox",
  tracking_script: '<script src="https://trakyo.link/api/js/latest.js"></script>',
  next_steps: ["a"],
  links: { docs: "https://trakyo.io/docs", mcp: "https://mcp.trakyo.io/mcp", dashboard: "https://app.trakyo.io/dashboard" },
};
const SELF = { object: "api_key", id: "key-1", scopes: ["links:read"], account: { id: "acc-1", name: "Acme" } };

let dir: string;
let out: string[];
let err: string[];
let calls: Array<{ url: string; init: RequestInit & { headers: Record<string, string> } }>;

function io(responses: Response[], extra: Record<string, unknown> = {}) {
  const fetch = vi.fn(async (url: string, init: RequestInit & { headers: Record<string, string> }) => {
    calls.push({ url, init });
    return responses.shift() ?? new Response("{}", { status: 500 });
  });
  return { out: (s: string) => out.push(s), err: (s: string) => err.push(s), cwd: dir, env: {}, fetch: fetch as never, configFile: join(dir, "cfg", "config.json"), ...extra };
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "trakyo-cli-"));
  out = []; err = []; calls = [];
});

describe("init", () => {
  it("makes a workspace, writes .env, warns when it is not ignored, never prints the key", async () => {
    const code = await run(["init"], io([json(201, SANDBOX)]));
    expect(code).toBe(0);
    expect(await readFile(join(dir, ".env"), "utf8")).toBe("TRAKYO_API_KEY=tky_test_secret123\n");
    expect((await stat(join(dir, ".env"))).mode & 0o777).toBe(0o600);
    const text = out.join("\n");
    expect(text).toContain(SANDBOX.claim_url);
    expect(text).toContain("not in .gitignore");
    expect(text).not.toContain("tky_test_secret123");
    expect(calls[0]!.url).toBe("https://api.trakyo.io/v1/sandbox");
    expect(calls[0]!.init.headers.authorization).toBeUndefined();
    expect(calls[0]!.init.headers["user-agent"]).toMatch(/trakyo-cli\//);
  });

  it("tightens an existing .env to 0600", async () => {
    await writeFile(join(dir, ".env"), "A=1\n", { mode: 0o644 });
    expect(await run(["init"], io([json(201, SANDBOX)]))).toBe(0);
    expect((await stat(join(dir, ".env"))).mode & 0o777).toBe(0o600);
  });

  it("--file takes a relative or an absolute path", async () => {
    expect(await run(["init", "--file", "config/keys.env"], io([json(201, SANDBOX)]))).toBe(1); // folder missing: key shown
    expect(err.join()).toContain("tky_test_secret123");
    const abs = join(dir, "abs.env");
    expect(await run(["init", "--file", abs], io([json(201, SANDBOX)]))).toBe(0);
    expect(await readFile(abs, "utf8")).toBe("TRAKYO_API_KEY=tky_test_secret123\n");
  });

  it("prefers .env.local and keeps what is in it", async () => {
    await writeFile(join(dir, ".env.local"), "OTHER=1");
    await writeFile(join(dir, ".gitignore"), ".env*.local\n");
    expect(await run(["init"], io([json(201, SANDBOX)]))).toBe(0);
    expect(await readFile(join(dir, ".env.local"), "utf8")).toBe("OTHER=1\nTRAKYO_API_KEY=tky_test_secret123\n");
    expect(out.join("\n")).not.toContain("not in .gitignore");
  });

  it("refuses to replace a key without --force, and makes no workspace", async () => {
    await writeFile(join(dir, ".env"), "TRAKYO_API_KEY=tky_live_keepme\n");
    expect(await run(["init"], io([]))).toBe(1);
    expect(calls).toHaveLength(0);
    expect(err.join()).toContain("--force");
    expect(await run(["init", "--force"], io([json(201, SANDBOX)]))).toBe(0);
    expect(await readFile(join(dir, ".env"), "utf8")).toBe("TRAKYO_API_KEY=tky_test_secret123\n");
  });

  it("--json gives an agent everything, the key included", async () => {
    expect(await run(["init", "--json"], io([json(201, SANDBOX)]))).toBe(0);
    const parsed = JSON.parse(out[0]!);
    expect(parsed).toMatchObject({ api_key: SANDBOX.api_key, claim_url: SANDBOX.claim_url, env_file: ".env", gitignored: false });
  });

  it("explains a refusal (daily limit) and writes nothing", async () => {
    const r = json(429, { error: { code: "sandbox_limit_reached", message: "Test workspaces are used up", doc_url: "https://trakyo.io/docs/errors/sandbox_limit_reached", request_id: "req_9" } });
    expect(await run(["init"], io([r]))).toBe(1);
    expect(err.join()).toMatch(/429 sandbox_limit_reached/);
    await expect(stat(join(dir, ".env"))).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });
});

describe("login, whoami, logout", () => {
  it("checks the key, saves it 0600, then uses it", async () => {
    expect(await run(["login", "--key", "tky_live_abc"], io([json(200, SELF)]))).toBe(0);
    const cfgFile = join(dir, "cfg", "config.json");
    expect(JSON.parse(await readFile(cfgFile, "utf8"))).toEqual({ apiKey: "tky_live_abc" });
    expect((await stat(cfgFile)).mode & 0o777).toBe(0o600);
    expect(await run(["whoami"], io([json(200, SELF)]))).toBe(0);
    expect(calls[1]!.init.headers.authorization).toBe("Bearer tky_live_abc");
    expect(out.join("\n")).toContain("acts on Acme");
    expect(await run(["logout"], io([]))).toBe(0);
    expect(await run(["whoami"], io([]))).toBe(1);
    expect(err.join()).toContain("npx trakyo init");
  });

  it("rejects a malformed key before any call", async () => {
    expect(await run(["login", "--key", "sk_live_x"], io([]))).toBe(1);
    expect(calls).toHaveLength(0);
  });

  it("does not save a key the API refuses", async () => {
    const r = json(401, { error: { code: "invalid_api_key", message: "bad" } });
    expect(await run(["login", "--key", "tky_live_bad"], io([r]))).toBe(1);
    await expect(stat(join(dir, "cfg", "config.json"))).rejects.toThrow();
  });

  it("reads a piped key with --key -", async () => {
    expect(await run(["login", "--key", "-"], io([json(200, SELF)], { readStdin: async () => "tky_test_piped\n" }))).toBe(0);
    expect(calls[0]!.init.headers.authorization).toBe("Bearer tky_test_piped");
  });

  it("asks for the key when none is given", async () => {
    const prompt = vi.fn(async () => "tky_test_typed\n");
    expect(await run(["login"], io([json(200, SELF)], { prompt }))).toBe(0);
    expect(prompt).toHaveBeenCalled();
  });

  it("whoami reads TRAKYO_API_KEY from .env in the folder", async () => {
    await writeFile(join(dir, ".env"), 'TRAKYO_API_KEY="tky_test_fromfile"\n');
    expect(await run(["whoami"], io([json(200, SELF)]))).toBe(0);
    expect(calls[0]!.init.headers.authorization).toBe("Bearer tky_test_fromfile");
  });
});

describe("api", () => {
  it("calls any endpoint with a query and a JSON body", async () => {
    await writeFile(join(dir, ".env"), "TRAKYO_API_KEY=tky_test_k\n");
    expect(await run(["api", "POST", "/v1/identify?x=1", "--data", '{"a":1}'], io([json(200, { ok: true })]))).toBe(0);
    expect(calls[0]!.url).toBe("https://api.trakyo.io/v1/identify?x=1");
    expect(calls[0]!.init.body).toBe('{"a":1}');
    expect(JSON.parse(out[0]!)).toEqual({ ok: true });
  });
  it("keeps the whole query: a second ? and repeated keys", async () => {
    await writeFile(join(dir, ".env"), "TRAKYO_API_KEY=tky_test_k\n");
    expect(await run(["api", "GET", "/v1/leads?q=a?b&source=x&source=y"], io([json(200, {})]))).toBe(0);
    expect(calls[0]!.url).toBe("https://api.trakyo.io/v1/leads?q=a%3Fb&source=x&source=y");
  });
  it("refuses --data on a GET", async () => {
    expect(await run(["api", "GET", "/v1/keys/self", "--data", "{}"], io([]))).toBe(2);
    expect(calls).toHaveLength(0);
  });
  it("login on the default host forgets an old staging host", async () => {
    expect(await run(["login", "--key", "tky_test_a", "--base-url", "https://api-staging.trakyo.io"], io([json(200, SELF)]))).toBe(0);
    expect(await run(["login", "--key", "tky_live_b", "--base-url", "https://api.trakyo.io"], io([json(200, SELF)]))).toBe(0);
    expect(JSON.parse(await readFile(join(dir, "cfg", "config.json"), "utf8"))).toEqual({ apiKey: "tky_live_b" });
  });
  it("refuses bad JSON and a bad method", async () => {
    expect(await run(["api", "POST", "/v1/x", "--data", "{"], io([]))).toBe(2);
    expect(await run(["api", "FETCH", "/v1/x"], io([]))).toBe(2);
    expect(calls).toHaveLength(0);
  });
});

it("prints help and the version", async () => {
  expect(await run([], io([]))).toBe(0);
  expect(out[0]).toContain("npx trakyo init");
  expect(await run(["--version"], io([]))).toBe(0);
  expect(await run(["nope"], io([]))).toBe(2);
});

describe("dotenv helpers", () => {
  it("reads and upserts the key", () => {
    expect(keyFromDotenv("A=1\nexport TRAKYO_API_KEY='tky_test_q'\n")).toBe("tky_test_q");
    expect(keyFromDotenv("TRAKYO_API_KEY=\n")).toBeUndefined();
    expect(upsertDotenv("TRAKYO_API_KEY=old\nB=2\n", "new", false)).toBeUndefined();
    expect(upsertDotenv("TRAKYO_API_KEY=old\nB=2\n", "new", true)).toBe("TRAKYO_API_KEY=new\nB=2\n");
    expect(upsertDotenv("B=2", "new", false)).toBe("B=2\nTRAKYO_API_KEY=new\n");
  });
  it("keeps CRLF files intact and replaces every key line on --force", () => {
    expect(upsertDotenv("A=1\r\nTRAKYO_API_KEY=old\r\nB=2\r\n", "NEW", true)).toBe("A=1\r\nTRAKYO_API_KEY=NEW\r\nB=2\r\n");
    expect(keyFromDotenv("A=1\r\nTRAKYO_API_KEY=k1\r\n")).toBe("k1");
    expect(upsertDotenv("TRAKYO_API_KEY=old\nFOO=1\nTRAKYO_API_KEY=old2\n", "NEW", true)).toBe("TRAKYO_API_KEY=NEW\nFOO=1\n");
    expect(upsertDotenv("TRAKYO_API_KEY=\nTRAKYO_API_KEY=old\n", "NEW", true)).toBe("TRAKYO_API_KEY=NEW\n");
    expect(upsertDotenv("A=1\r\n", "NEW", false)).toBe("A=1\r\nTRAKYO_API_KEY=NEW\r\n");
  });
  it("drops an inline comment from an unquoted value", () => {
    expect(keyFromDotenv("TRAKYO_API_KEY=tky_test_abc # note\n")).toBe("tky_test_abc");
    expect(keyFromDotenv('TRAKYO_API_KEY="tky_test_a#b"\n')).toBe("tky_test_a#b");
    expect(keyFromDotenv('TRAKYO_API_KEY="tky_live_x" # note\n')).toBe("tky_live_x");
    expect(keyFromDotenv("TRAKYO_API_KEY='tky_live_y'   # note\n")).toBe("tky_live_y");
  });
  it("a directory pattern does not cover the file", () => {
    expect(gitignoreCovers(".env/\n", ".env")).toBe(false);
  });
  it("knows common .gitignore lines", () => {
    expect(gitignoreCovers(".env\n", ".env")).toBe(true);
    expect(gitignoreCovers(".env*\n", ".env.local")).toBe(true);
    expect(gitignoreCovers("/.env.local\n", ".env.local")).toBe(true);
    expect(gitignoreCovers("# .env\nnode_modules\n", ".env")).toBe(false);
    expect(gitignoreCovers(".env*.local\n", ".env.local")).toBe(true);
    expect(gitignoreCovers(".env*.local\n", ".env")).toBe(false);
    expect(gitignoreCovers(".env*\n!.env.example\n", ".env")).toBe(true);
    expect(gitignoreCovers(".env*\n!.env\n", ".env")).toBe(false);
  });
});

describe("init next steps", () => {
  it("shows the tracking host and the verify command to run next", async () => {
    const withHost = { ...SANDBOX, tracking_host: "ws-abc.trky.io", tracking_script: '<script src="https://ws-abc.trky.io/api/js/latest.js"></script>' };
    expect(await run(["init"], io([json(201, withHost)]))).toBe(0);
    const text = out.join("\n");
    expect(text).toContain("Tracking host: ws-abc.trky.io");
    expect(text).toContain("npx trakyo verify --url http://localhost:3000");
    expect(text).not.toContain("tky_test_secret123");
  });
});

// npm 11 drops a bin written "./dist/cli.js" at publish ("script name ... was invalid and removed"), so the
// published package would have no `npx trakyo`. Keep it in the form npm keeps.
import { readFileSync } from "node:fs";
import { fileURLToPath as toPath } from "node:url";
describe("package.json bin", () => {
  it("names the CLI as dist/cli.js, the form npm 11 keeps", () => {
    const pkg = JSON.parse(readFileSync(toPath(new URL("../package.json", import.meta.url)), "utf8"));
    expect(pkg.bin).toEqual({ trakyo: "dist/cli.js" });
  });
});
